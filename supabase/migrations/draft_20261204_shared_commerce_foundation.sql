-- DRAFT ONLY — Star Visuals shared commerce foundation.
-- This file is intentionally NOT applied to Supabase.
-- Review against a verified backup/staging restore before execution.
-- RLS is enabled on all new tables, including the missing course_lesson_materials table; policies are deliberately deferred until
-- the existing admin helper functions and frontend read paths are verified.

begin;

create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete restrict,
  order_number text not null unique,
  currency text not null default 'INR' check (currency = 'INR'),
  subtotal numeric(12,2) not null check (subtotal >= 0),
  discount_amount numeric(12,2) not null default 0 check (discount_amount >= 0),
  tax_amount numeric(12,2) not null default 0 check (tax_amount >= 0),
  total_amount numeric(12,2) not null check (total_amount >= 0),
  status text not null default 'pending_payment'
    check (status in ('draft','pending_payment','paid','partially_refunded','refunded','cancelled','failed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  paid_at timestamptz,
  constraint orders_amount_consistency check (
    discount_amount <= subtotal and
    total_amount = subtotal - discount_amount + tax_amount
  )
);

create index if not exists orders_user_created_idx
  on public.orders(user_id, created_at desc);
create index if not exists orders_status_created_idx
  on public.orders(status, created_at desc);

create table if not exists public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  item_type text not null check (item_type in ('asset','course','service')),
  asset_id uuid references public.asset_library(id) on delete restrict,
  course_id bigint references public.courses(id) on delete restrict,
  service_package_id uuid references public.service_packages(id) on delete restrict,
  title_snapshot text not null,
  description_snapshot text,
  quantity integer not null default 1 check (quantity > 0),
  unit_price numeric(12,2) not null check (unit_price >= 0),
  line_total numeric(12,2) not null check (line_total >= 0),
  created_at timestamptz not null default now(),
  constraint order_items_one_product check (
    num_nonnulls(asset_id, course_id, service_package_id) = 1
  ),
  constraint order_items_type_matches_product check (
    (item_type = 'asset' and asset_id is not null) or
    (item_type = 'course' and course_id is not null) or
    (item_type = 'service' and service_package_id is not null)
  ),
  constraint order_items_line_total check (line_total = unit_price * quantity)
);

create index if not exists order_items_order_idx on public.order_items(order_id);

create table if not exists public.payment_transactions (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete restrict,
  provider text not null default 'razorpay',
  provider_order_id text,
  provider_payment_id text,
  amount numeric(12,2) not null check (amount > 0),
  currency text not null default 'INR' check (currency = 'INR'),
  status text not null default 'created'
    check (status in ('created','authorized','captured','failed','cancelled','refunded','partially_refunded')),
  payment_method text,
  failure_code text,
  failure_description text,
  provider_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  captured_at timestamptz
);

create unique index if not exists payment_transactions_provider_payment_uidx
  on public.payment_transactions(provider, provider_payment_id)
  where provider_payment_id is not null;
create index if not exists payment_transactions_order_idx
  on public.payment_transactions(order_id, created_at desc);
create unique index if not exists payment_transactions_provider_order_uidx
  on public.payment_transactions(provider, provider_order_id)
  where provider_order_id is not null;

create table if not exists public.payment_webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  event_id text not null,
  event_type text not null,
  payload jsonb not null default '{}'::jsonb,
  processing_status text not null default 'received'
    check (processing_status in ('received','processing','processed','ignored','failed')),
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  constraint payment_webhook_events_provider_event_unique unique(provider, event_id)
);

create index if not exists payment_webhook_events_status_idx
  on public.payment_webhook_events(processing_status, received_at);

create table if not exists public.service_quotes (
  id uuid primary key default gen_random_uuid(),
  project_request_id uuid not null references public.project_requests(id) on delete cascade,
  version integer not null check (version > 0),
  amount numeric(12,2) not null check (amount > 0),
  currency text not null default 'INR' check (currency = 'INR'),
  scope_of_work text not null,
  revision_limit integer not null default 1 check (revision_limit >= 0),
  estimated_delivery_days integer check (estimated_delivery_days is null or estimated_delivery_days > 0),
  status text not null default 'draft'
    check (status in ('draft','sent','accepted','rejected','expired','superseded')),
  expires_at timestamptz,
  sent_at timestamptz,
  responded_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint service_quotes_request_version_unique unique(project_request_id, version)
);

create index if not exists service_quotes_request_status_idx
  on public.service_quotes(project_request_id, status);

create table if not exists public.service_projects (
  id uuid primary key default gen_random_uuid(),
  project_request_id uuid not null unique references public.project_requests(id) on delete restrict,
  order_id uuid references public.orders(id) on delete restrict,
  user_id uuid not null references auth.users(id) on delete restrict,
  assigned_admin_id uuid references auth.users(id) on delete set null,
  status text not null default 'awaiting_payment'
    check (status in ('awaiting_payment','queued','in_progress','review','revision','completed','cancelled','refunded')),
  deadline timestamptz,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists service_projects_user_status_idx
  on public.service_projects(user_id, status);
create index if not exists service_projects_assignee_status_idx
  on public.service_projects(assigned_admin_id, status);

create table if not exists public.service_messages (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.service_projects(id) on delete cascade,
  sender_id uuid not null references auth.users(id) on delete restrict,
  message text not null,
  attachment_path text,
  created_at timestamptz not null default now(),
  constraint service_messages_message_nonempty check (length(trim(message)) > 0 or attachment_path is not null)
);

create index if not exists service_messages_project_created_idx
  on public.service_messages(project_id, created_at);

create unique index if not exists course_lessons_course_id_id_uidx
  on public.course_lessons(course_id, id);

create table if not exists public.course_progress (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  course_id bigint not null references public.courses(id) on delete cascade,
  lesson_id bigint not null,
  completed boolean not null default false,
  last_position_seconds integer not null default 0 check (last_position_seconds >= 0),
  completed_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint course_progress_user_lesson_unique unique(user_id, lesson_id),
  constraint course_progress_lesson_course_fkey
    foreign key(course_id, lesson_id)
    references public.course_lessons(course_id, id) on delete cascade
);

create index if not exists course_progress_user_course_idx
  on public.course_progress(user_id, course_id);

-- Existing frontend references this table, but it is absent from the current database.
-- Add it as part of the course-content foundation so lesson materials can be managed.
create table if not exists public.course_lesson_materials (
  id uuid primary key default gen_random_uuid(),
  lesson_id bigint not null references public.course_lessons(id) on delete cascade,
  title text not null,
  material_type text not null default 'file',
  file_path text,
  external_url text,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  constraint course_lesson_materials_source_check check (
    num_nonnulls(file_path, external_url) = 1
  )
);

create index if not exists course_lesson_materials_lesson_order_idx
  on public.course_lesson_materials(lesson_id, sort_order, created_at);

create table if not exists public.asset_favorites (
  user_id uuid not null references auth.users(id) on delete cascade,
  asset_id uuid not null references public.asset_library(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key(user_id, asset_id)
);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  type text not null,
  title text not null,
  message text not null,
  related_type text,
  related_id uuid,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists notifications_user_created_idx
  on public.notifications(user_id, created_at desc);
create index if not exists notifications_unread_idx
  on public.notifications(user_id, created_at desc) where read_at is null;

create table if not exists public.admin_activity_logs (
  id uuid primary key default gen_random_uuid(),
  admin_id uuid references auth.users(id) on delete set null,
  action text not null,
  entity_type text not null,
  entity_id text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists admin_activity_logs_created_idx
  on public.admin_activity_logs(created_at desc);

-- Additive catalog fields. Existing columns and values are retained.
alter table public.service_packages
  add column if not exists price_inr numeric(12,2),
  add column if not exists pricing_mode text not null default 'custom',
  add column if not exists currency text not null default 'INR',
  add column if not exists included_revisions integer,
  add column if not exists estimated_delivery_days integer;

alter table public.courses
  add column if not exists access_type text not null default 'paid',
  add column if not exists is_preview_enabled boolean not null default true;

alter table public.course_lessons
  add column if not exists is_preview boolean not null default false,
  add column if not exists duration_seconds integer,
  add column if not exists lesson_description text,
  add column if not exists storage_path text;

alter table public.project_requests
  add column if not exists request_type text not null default 'custom',
  add column if not exists service_package_id uuid references public.service_packages(id) on delete set null;

-- Enable RLS immediately. No client policies are added in this foundation draft;
-- a follow-up policy migration must be applied before any client app reads/writes
-- these tables. This is fail-closed by default.
alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.payment_transactions enable row level security;
alter table public.payment_webhook_events enable row level security;
alter table public.service_quotes enable row level security;
alter table public.service_projects enable row level security;
alter table public.service_messages enable row level security;
alter table public.course_progress enable row level security;
alter table public.course_lesson_materials enable row level security;
alter table public.asset_favorites enable row level security;
alter table public.notifications enable row level security;
alter table public.admin_activity_logs enable row level security;

commit;
