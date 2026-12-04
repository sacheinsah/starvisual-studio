-- DRAFT ONLY — service checkout and quotation order links.
-- Prerequisite: draft_20261204_shared_commerce_foundation.sql.
-- Apply only after a verified staging restore; do not run on production.

begin;

alter table public.order_items
  add column if not exists service_quote_id uuid references public.service_quotes(id) on delete restrict,
  add column if not exists project_request_id uuid references public.project_requests(id) on delete restrict;

alter table public.order_items
  drop constraint if exists order_items_one_product,
  drop constraint if exists order_items_type_matches_product;

alter table public.order_items
  add constraint order_items_one_product check (
    num_nonnulls(asset_id, course_id, service_package_id, service_quote_id) = 1
  ),
  add constraint order_items_type_matches_product check (
    (item_type = 'asset' and asset_id is not null and course_id is null and service_package_id is null and service_quote_id is null and project_request_id is null)
    or (item_type = 'course' and course_id is not null and asset_id is null and service_package_id is null and service_quote_id is null and project_request_id is null)
    or (item_type = 'service' and asset_id is null and course_id is null and num_nonnulls(service_package_id, service_quote_id) = 1 and project_request_id is not null)
  );

create unique index if not exists order_items_service_quote_uidx
  on public.order_items(service_quote_id)
  where item_type = 'service' and service_quote_id is not null;

create unique index if not exists order_items_service_request_package_uidx
  on public.order_items(project_request_id, service_package_id)
  where item_type = 'service' and project_request_id is not null and service_package_id is not null;

create index if not exists order_items_project_request_idx
  on public.order_items(project_request_id)
  where project_request_id is not null;

create unique index if not exists service_projects_order_uidx
  on public.service_projects(order_id)
  where order_id is not null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'service_packages_pricing_mode_check'
      and conrelid = 'public.service_packages'::regclass
  ) then
    alter table public.service_packages
      add constraint service_packages_pricing_mode_check
      check (pricing_mode in ('fixed', 'custom'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'service_packages_fixed_price_check'
      and conrelid = 'public.service_packages'::regclass
  ) then
    alter table public.service_packages
      add constraint service_packages_fixed_price_check
      check (pricing_mode <> 'fixed' or (price_inr is not null and price_inr > 0));
  end if;
end $$;

commit;
