-- DRAFT ONLY — Star Visuals Phase 7 project collaboration and delivery.
-- Apply only after restoring a verified staging database and applying the
-- shared commerce foundation + commerce security migrations in order.
-- This migration is NOT applied to any Supabase project.
begin;
alter table public.service_projects
  add column if not exists revision_count integer not null default 0,
  add column if not exists revision_limit integer not null default 1,
  add column if not exists customer_reviewed_at timestamptz;
create table if not exists public.service_project_files (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.service_projects(id) on delete cascade,
  uploaded_by uuid not null references auth.users(id) on delete restrict,
  file_name text not null, storage_path text not null unique,
  mime_type text not null default 'application/octet-stream',
  size_bytes bigint not null check (size_bytes > 0),
  file_kind text not null default 'delivery' check (file_kind in ('delivery','source','reference')),
  customer_visible boolean not null default true, created_at timestamptz not null default now()
);
create index if not exists service_project_files_project_created_idx on public.service_project_files(project_id, created_at desc);
create table if not exists public.service_revision_requests (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.service_projects(id) on delete cascade,
  requested_by uuid not null references auth.users(id) on delete restrict,
  message text not null check (length(trim(message)) > 0),
  status text not null default 'open' check (status in ('open','accepted','declined','completed')),
  admin_response text, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists service_revision_requests_project_created_idx on public.service_revision_requests(project_id, created_at desc);
alter table public.service_project_files enable row level security;
alter table public.service_revision_requests enable row level security;
drop policy if exists "service project files participant read" on public.service_project_files;
create policy "service project files participant read" on public.service_project_files for select to authenticated
using (public.is_admin() or (customer_visible = true and exists (
  select 1 from public.service_projects p where p.id = service_project_files.project_id and p.user_id = (select auth.uid())
)));
drop policy if exists "service project files admin manage" on public.service_project_files;
create policy "service project files admin manage" on public.service_project_files for all to authenticated
using (public.is_admin()) with check (public.is_admin());
drop policy if exists "service revision requests participant read" on public.service_revision_requests;
create policy "service revision requests participant read" on public.service_revision_requests for select to authenticated
using (public.is_admin() or exists (
  select 1 from public.service_projects p where p.id = service_revision_requests.project_id and p.user_id = (select auth.uid())
));
drop policy if exists "service revision requests customer insert" on public.service_revision_requests;
create policy "service revision requests customer insert" on public.service_revision_requests for insert to authenticated
with check (
  requested_by = (select auth.uid()) and exists (
    select 1 from public.service_projects p where p.id = service_revision_requests.project_id
      and p.user_id = (select auth.uid()) and p.status in ('review','revision')
      and p.revision_count < p.revision_limit
  )
);
drop policy if exists "service revision requests admin manage" on public.service_revision_requests;
create policy "service revision requests admin manage" on public.service_revision_requests for all to authenticated
using (public.is_admin()) with check (public.is_admin());
insert into storage.buckets (id, name, public, file_size_limit)
values ('service-project-files','service-project-files',false,536870912)
on conflict (id) do update set public=false, file_size_limit=excluded.file_size_limit;
drop policy if exists "service project files admin upload" on storage.objects;
create policy "service project files admin upload" on storage.objects for insert to authenticated
with check (bucket_id='service-project-files' and public.is_admin() and exists (
  select 1 from public.service_projects p where storage.objects.name like (p.id::text || '/%')
));
drop policy if exists "service project files participant download" on storage.objects;
create policy "service project files participant download" on storage.objects for select to authenticated
using (bucket_id='service-project-files' and exists (
  select 1 from public.service_project_files f join public.service_projects p on p.id=f.project_id
  where f.storage_path=storage.objects.name and (public.is_admin() or (f.customer_visible=true and p.user_id=(select auth.uid())))
));
drop policy if exists "service project files admin delete" on storage.objects;
create policy "service project files admin delete" on storage.objects for delete to authenticated
using (bucket_id='service-project-files' and public.is_admin());
commit;
