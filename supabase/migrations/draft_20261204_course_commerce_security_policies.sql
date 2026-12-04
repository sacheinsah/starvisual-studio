-- DRAFT ONLY — Star Visuals course-access and commerce RLS policies.
-- Prerequisite: draft_20261204_shared_commerce_foundation.sql has been reviewed
-- and applied in a restored staging environment. This file is NOT applied.
-- Uses the existing public.is_admin() helper (role='admin'); do not revoke its
-- anon EXECUTE grant until anon-facing catalogue policies are refactored.

begin;

-- Course lesson rows: only published lessons for enrolled customers, admins,
-- or explicitly enabled preview lessons. UI checks are not authorization.
drop policy if exists "Users can view course lessons" on public.course_lessons;
drop policy if exists "course lessons enrolled or admin read" on public.course_lessons;
drop policy if exists "course lessons public preview read" on public.course_lessons;

create policy "course lessons public preview read"
on public.course_lessons for select to anon, authenticated
using (
  published = true
  and is_preview = true
  and exists (
    select 1 from public.courses c
    where c.id = course_lessons.course_id
      and c.published = true
      and c.is_preview_enabled = true
  )
);

create policy "course lessons enrolled or admin read"
on public.course_lessons for select to authenticated
using (
  public.is_admin()
  or (
    published = true
    and exists (
      select 1 from public.enrollments e
      where e.course_id = course_lessons.course_id
        and e.user_id = (select auth.uid())
    )
  )
);

drop policy if exists "course lessons admin update" on public.course_lessons;
create policy "course lessons admin update"
on public.course_lessons for update to authenticated
using (public.is_admin())
with check (public.is_admin());

drop policy if exists "course lessons admin delete" on public.course_lessons;
create policy "course lessons admin delete"
on public.course_lessons for delete to authenticated
using (public.is_admin());

-- Customers must never create their own paid enrollment. Edge Functions using
-- the server-only service role create enrollments after verified payment or
-- after checking that the published course is genuinely free.
drop policy if exists "users can create their own enrollments" on public.enrollments;
drop policy if exists "enrollments admin manage" on public.enrollments;
create policy "enrollments admin manage"
on public.enrollments for all to authenticated
using (public.is_admin())
with check (public.is_admin());

-- Lesson materials: metadata is visible only to admins, enrolled students,
-- and enabled preview users. The Storage object policy below separately guards
-- the actual private files.
drop policy if exists "course materials enrolled or preview read" on public.course_lesson_materials;
create policy "course materials enrolled or preview read"
on public.course_lesson_materials for select to anon, authenticated
using (
  exists (
    select 1
    from public.course_lessons l
    join public.courses c on c.id = l.course_id
    where l.id = course_lesson_materials.lesson_id
      and l.published = true
      and (
        public.is_admin()
        or (
          l.is_preview = true
          and c.published = true
          and c.is_preview_enabled = true
        )
        or exists (
          select 1 from public.enrollments e
          where e.course_id = l.course_id
            and e.user_id = (select auth.uid())
        )
      )
  )
);

drop policy if exists "course materials admin manage" on public.course_lesson_materials;
create policy "course materials admin manage"
on public.course_lesson_materials for all to authenticated
using (public.is_admin())
with check (public.is_admin());

-- Private course files are readable only if their exact Storage object path
-- belongs to a published lesson/material the current user is entitled to view.
drop policy if exists "Enrolled users can read course files" on storage.objects;
create policy "Enrolled users and preview viewers can read course files"
on storage.objects for select to anon, authenticated
using (
  bucket_id = 'course-files'
  and (
    (select auth.uid()) is not null and public.is_admin()
    or exists (
      select 1
      from public.course_lessons l
      join public.enrollments e on e.course_id = l.course_id
      where l.published = true
        and e.user_id = (select auth.uid())
        and (l.file_path = storage.objects.name or l.storage_path = storage.objects.name)
    )
    or exists (
      select 1
      from public.course_lesson_materials m
      join public.course_lessons l on l.id = m.lesson_id
      join public.enrollments e on e.course_id = l.course_id
      where l.published = true
        and e.user_id = (select auth.uid())
        and m.file_path = storage.objects.name
    )
    or exists (
      select 1
      from public.course_lessons l
      join public.courses c on c.id = l.course_id
      where l.published = true
        and l.is_preview = true
        and c.published = true
        and c.is_preview_enabled = true
        and (l.file_path = storage.objects.name or l.storage_path = storage.objects.name)
    )
    or exists (
      select 1
      from public.course_lesson_materials m
      join public.course_lessons l on l.id = m.lesson_id
      join public.courses c on c.id = l.course_id
      where l.published = true
        and l.is_preview = true
        and c.published = true
        and c.is_preview_enabled = true
        and m.file_path = storage.objects.name
    )
  )
);

-- Shared commerce tables: customers can read only their own records.
-- All creation and payment-state changes happen in trusted Edge Functions.
drop policy if exists "orders owner read" on public.orders;
create policy "orders owner read"
on public.orders for select to authenticated
using (user_id = (select auth.uid()) or public.is_admin());

drop policy if exists "orders admin manage" on public.orders;
create policy "orders admin manage"
on public.orders for all to authenticated
using (public.is_admin())
with check (public.is_admin());

drop policy if exists "order items owner read" on public.order_items;
create policy "order items owner read"
on public.order_items for select to authenticated
using (
  exists (
    select 1 from public.orders o
    where o.id = order_items.order_id
      and (o.user_id = (select auth.uid()) or public.is_admin())
  )
);

drop policy if exists "order items admin manage" on public.order_items;
create policy "order items admin manage"
on public.order_items for all to authenticated
using (public.is_admin())
with check (public.is_admin());

drop policy if exists "payment transactions owner read" on public.payment_transactions;
create policy "payment transactions owner read"
on public.payment_transactions for select to authenticated
using (
  exists (
    select 1 from public.orders o
    where o.id = payment_transactions.order_id
      and (o.user_id = (select auth.uid()) or public.is_admin())
  )
);

drop policy if exists "payment transactions admin manage" on public.payment_transactions;
create policy "payment transactions admin manage"
on public.payment_transactions for all to authenticated
using (public.is_admin())
with check (public.is_admin());

drop policy if exists "payment webhook events admin read" on public.payment_webhook_events;
create policy "payment webhook events admin read"
on public.payment_webhook_events for select to authenticated
using (public.is_admin());

drop policy if exists "service quotes owner read" on public.service_quotes;
create policy "service quotes owner read"
on public.service_quotes for select to authenticated
using (
  public.is_admin()
  or exists (
    select 1 from public.project_requests r
    where r.id = service_quotes.project_request_id
      and r.user_id = (select auth.uid())
  )
);

drop policy if exists "service quotes admin manage" on public.service_quotes;
create policy "service quotes admin manage"
on public.service_quotes for all to authenticated
using (public.is_admin())
with check (public.is_admin());

drop policy if exists "service projects owner read" on public.service_projects;
create policy "service projects owner read"
on public.service_projects for select to authenticated
using (user_id = (select auth.uid()) or public.is_admin());

drop policy if exists "service projects admin manage" on public.service_projects;
create policy "service projects admin manage"
on public.service_projects for all to authenticated
using (public.is_admin())
with check (public.is_admin());

drop policy if exists "service messages project participants read" on public.service_messages;
create policy "service messages project participants read"
on public.service_messages for select to authenticated
using (
  public.is_admin()
  or exists (
    select 1 from public.service_projects p
    where p.id = service_messages.project_id
      and p.user_id = (select auth.uid())
  )
);

drop policy if exists "service messages customer insert" on public.service_messages;
create policy "service messages customer insert"
on public.service_messages for insert to authenticated
with check (
  sender_id = (select auth.uid())
  and exists (
    select 1 from public.service_projects p
    where p.id = service_messages.project_id
      and p.user_id = (select auth.uid())
  )
);

drop policy if exists "service messages admin manage" on public.service_messages;
create policy "service messages admin manage"
on public.service_messages for all to authenticated
using (public.is_admin())
with check (public.is_admin());

drop policy if exists "course progress owner manage" on public.course_progress;
create policy "course progress owner manage"
on public.course_progress for all to authenticated
using (
  user_id = (select auth.uid())
  and exists (
    select 1 from public.enrollments e
    where e.user_id = (select auth.uid())
      and e.course_id = course_progress.course_id
  )
)
with check (
  user_id = (select auth.uid())
  and exists (
    select 1 from public.enrollments e
    where e.user_id = (select auth.uid())
      and e.course_id = course_progress.course_id
  )
);

drop policy if exists "course progress admin manage" on public.course_progress;
create policy "course progress admin manage"
on public.course_progress for all to authenticated
using (public.is_admin())
with check (public.is_admin());

drop policy if exists "asset favorites owner manage" on public.asset_favorites;
create policy "asset favorites owner manage"
on public.asset_favorites for all to authenticated
using (user_id = (select auth.uid()))
with check (user_id = (select auth.uid()));

drop policy if exists "notifications owner read" on public.notifications;
create policy "notifications owner read"
on public.notifications for select to authenticated
using (user_id = (select auth.uid()));

drop policy if exists "admin activity logs admin read" on public.admin_activity_logs;
create policy "admin activity logs admin read"
on public.admin_activity_logs for select to authenticated
using (public.is_admin());

commit;
