-- ============================================================================
-- Security-Aware Municipal Library Management System
-- Migration 0: Core schema
--
-- Maps to:
--   * Class diagram (interim report ?5.2): Library, UserProfile, CatalogItem,
--     LibraryItem, Copy, Material, Subject, ShelfLocation, BorrowRequest,
--     BorrowTransaction, MembershipRequest, NewCatalogRequest, AuditLog
--   * ER diagram (?5.3)
--   * Functional requirements (?3.1) and NFR performance targets (?3.2)
-- ============================================================================

create extension if not exists "pgcrypto";   -- gen_random_uuid()
create extension if not exists "pg_trgm";    -- trigram indexes for fast title/author search (NFR ?3.2)
create extension if not exists "citext";     -- case-insensitive emails

-- ----------------------------------------------------------------------------
-- Enums
-- ----------------------------------------------------------------------------

do $$ begin
  create type public.user_role as enum ('system_admin', 'library_admin', 'staff', 'member');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.copy_status as enum ('available', 'borrowed', 'reserved', 'lost', 'withdrawn');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.membership_request_status as enum ('pending', 'approved', 'rejected');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.borrow_request_status as enum ('pending', 'approved', 'rejected', 'cancelled', 'fulfilled');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.borrow_transaction_status as enum ('issued', 'returned', 'overdue', 'lost');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.new_catalog_request_status as enum ('pending', 'approved', 'rejected');
exception when duplicate_object then null; end $$;

-- ----------------------------------------------------------------------------
-- Libraries
-- ----------------------------------------------------------------------------

create table if not exists public.libraries (
  id              uuid primary key default gen_random_uuid(),
  name            text not null unique,
  city            text,
  address         text,
  contact_email   citext,
  contact_phone   text,
  operating_hours text,
  description     text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

-- ----------------------------------------------------------------------------
-- Profiles (extends auth.users; ?5.3)
-- Status: 0 = pending, 1 = active, -1 = disabled
-- ----------------------------------------------------------------------------

create table if not exists public.profiles (
  id                      uuid primary key default gen_random_uuid(),
  user_id                 uuid not null unique references auth.users(id) on delete cascade,
  role                    public.user_role not null default 'member',
  library_id              uuid references public.libraries(id) on delete restrict,
  status                  smallint not null default 0,        -- 0 pending, 1 active, -1 disabled
  full_name               text,
  access_code             text unique,                         -- generated on member approval (?6.4)
  is_membership_officer   boolean not null default false,
  mfa_enabled             boolean not null default false,
  phone                   text,
  address                 text,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  constraint profiles_status_chk check (status in (-1, 0, 1)),
  -- A system_admin must NOT have a library; everyone else MUST have one
  constraint profiles_library_role_chk check (
    (role = 'system_admin' and library_id is null)
    or (role <> 'system_admin' and library_id is not null)
  )
);

create index if not exists profiles_library_idx on public.profiles(library_id);
create index if not exists profiles_role_status_idx on public.profiles(role, status);
create index if not exists profiles_access_code_idx on public.profiles(access_code) where access_code is not null;

-- ----------------------------------------------------------------------------
-- Lookup tables: materials, subjects
-- ----------------------------------------------------------------------------

create table if not exists public.materials (
  id   uuid primary key default gen_random_uuid(),
  name text not null unique
);

create table if not exists public.subjects (
  id   uuid primary key default gen_random_uuid(),
  name text not null unique
);

-- ----------------------------------------------------------------------------
-- Shelf locations (per library)
-- ----------------------------------------------------------------------------

create table if not exists public.shelf_locations (
  id          uuid primary key default gen_random_uuid(),
  library_id  uuid not null references public.libraries(id) on delete cascade,
  code        text not null,
  description text,
  created_at  timestamptz not null default now(),
  unique (library_id, code)
);

create index if not exists shelf_locations_library_idx on public.shelf_locations(library_id);

-- ----------------------------------------------------------------------------
-- Catalog items: title-level metadata (shared across libraries)
-- ----------------------------------------------------------------------------

create table if not exists public.catalog_items (
  id               uuid primary key default gen_random_uuid(),
  title            text not null,
  author           text,
  isbn             text unique,
  language         text,
  publication_year integer,
  description      text,
  material_id      uuid references public.materials(id) on delete set null,
  subject_id       uuid references public.subjects(id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- B-tree + trigram indexes to satisfy NFR ?3.2 (catalog search <= 2s)
create index if not exists catalog_items_title_trgm_idx on public.catalog_items using gin (title gin_trgm_ops);
create index if not exists catalog_items_author_trgm_idx on public.catalog_items using gin (author gin_trgm_ops);
create index if not exists catalog_items_isbn_idx on public.catalog_items(isbn);
create index if not exists catalog_items_material_idx on public.catalog_items(material_id);
create index if not exists catalog_items_subject_idx on public.catalog_items(subject_id);

-- ----------------------------------------------------------------------------
-- Library items: a library's holding of a catalog item
-- ----------------------------------------------------------------------------

create table if not exists public.library_items (
  id                uuid primary key default gen_random_uuid(),
  library_id        uuid not null references public.libraries(id) on delete cascade,
  catalog_item_id   uuid not null references public.catalog_items(id) on delete restrict,
  shelf_location_id uuid references public.shelf_locations(id) on delete set null,
  notes             text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (library_id, catalog_item_id)
);

create index if not exists library_items_library_idx on public.library_items(library_id);
create index if not exists library_items_catalog_idx on public.library_items(catalog_item_id);
create index if not exists library_items_lib_cat_idx on public.library_items(library_id, catalog_item_id);

-- ----------------------------------------------------------------------------
-- Copies: a single physical copy of a library item
-- ----------------------------------------------------------------------------

create table if not exists public.copies (
  id              uuid primary key default gen_random_uuid(),
  library_item_id uuid not null references public.library_items(id) on delete cascade,
  barcode         text unique,
  status          public.copy_status not null default 'available',
  acquired_at     date default current_date,
  notes           text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create index if not exists copies_library_item_idx on public.copies(library_item_id);
create index if not exists copies_status_idx on public.copies(library_item_id, status);

-- ----------------------------------------------------------------------------
-- Membership requests
-- ----------------------------------------------------------------------------

create table if not exists public.membership_requests (
  id                    uuid primary key default gen_random_uuid(),
  applicant_user_id     uuid references auth.users(id) on delete set null,
  applicant_email       citext not null,
  applicant_full_name   text not null,
  applicant_phone       text,
  applicant_address     text,
  library_id            uuid not null references public.libraries(id) on delete restrict,
  status                public.membership_request_status not null default 'pending',
  reviewed_by           uuid references public.profiles(id) on delete set null,
  reviewed_at           timestamptz,
  rejection_reason      text,
  requested_at          timestamptz not null default now()
);

create index if not exists membership_requests_lib_status_idx on public.membership_requests(library_id, status);
create index if not exists membership_requests_email_idx on public.membership_requests(applicant_email);

-- ----------------------------------------------------------------------------
-- Staff invitations (justified addition: ?3.1 invitation flow)
-- ----------------------------------------------------------------------------

create table if not exists public.staff_invitations (
  id           uuid primary key default gen_random_uuid(),
  email        citext not null,
  role         public.user_role not null check (role in ('staff', 'library_admin', 'system_admin')),
  library_id   uuid references public.libraries(id) on delete cascade,
  token_hash   text not null unique,                -- SHA-256 of the random token
  invited_by   uuid references public.profiles(id) on delete set null,
  expires_at   timestamptz not null default now() + interval '7 days',
  accepted_at  timestamptz,
  accepted_by  uuid references public.profiles(id) on delete set null,
  created_at   timestamptz not null default now(),
  -- system_admin invitations have no library; everyone else does
  constraint staff_invitations_role_library_chk check (
    (role = 'system_admin' and library_id is null)
    or (role <> 'system_admin' and library_id is not null)
  )
);

create index if not exists staff_invitations_email_idx on public.staff_invitations(email);
create index if not exists staff_invitations_pending_idx on public.staff_invitations(library_id) where accepted_at is null;

-- ----------------------------------------------------------------------------
-- Borrow requests + transactions
-- ----------------------------------------------------------------------------

create table if not exists public.borrow_requests (
  id              uuid primary key default gen_random_uuid(),
  member_id       uuid not null references public.profiles(id) on delete cascade,
  library_item_id uuid not null references public.library_items(id) on delete cascade,
  status          public.borrow_request_status not null default 'pending',
  requested_at    timestamptz not null default now(),
  reviewed_by     uuid references public.profiles(id) on delete set null,
  reviewed_at     timestamptz,
  rejection_reason text
);

create index if not exists borrow_requests_member_idx on public.borrow_requests(member_id);
create index if not exists borrow_requests_status_idx on public.borrow_requests(library_item_id, status);

create table if not exists public.borrow_transactions (
  id                uuid primary key default gen_random_uuid(),
  borrow_request_id uuid references public.borrow_requests(id) on delete set null,
  member_id         uuid not null references public.profiles(id) on delete restrict,
  copy_id           uuid not null references public.copies(id) on delete restrict,
  issued_by         uuid references public.profiles(id) on delete set null,
  issued_at         timestamptz not null default now(),
  due_at            timestamptz not null,
  returned_at       timestamptz,
  returned_by       uuid references public.profiles(id) on delete set null,
  status            public.borrow_transaction_status not null default 'issued'
);

create index if not exists borrow_transactions_member_status_idx on public.borrow_transactions(member_id, status);
create index if not exists borrow_transactions_copy_status_idx on public.borrow_transactions(copy_id, status);
create index if not exists borrow_transactions_due_idx on public.borrow_transactions(status, due_at);

-- ----------------------------------------------------------------------------
-- New-catalog-item suggestions from members
-- ----------------------------------------------------------------------------

create table if not exists public.new_catalog_requests (
  id           uuid primary key default gen_random_uuid(),
  member_id    uuid not null references public.profiles(id) on delete cascade,
  library_id   uuid not null references public.libraries(id) on delete cascade,
  title        text not null,
  author       text,
  isbn         text,
  notes        text,
  status       public.new_catalog_request_status not null default 'pending',
  reviewed_by  uuid references public.profiles(id) on delete set null,
  reviewed_at  timestamptz,
  created_at   timestamptz not null default now()
);

create index if not exists new_catalog_requests_lib_status_idx on public.new_catalog_requests(library_id, status);

-- ----------------------------------------------------------------------------
-- Audit logs (?5.3, ?6.4)
-- ----------------------------------------------------------------------------

create table if not exists public.audit_logs (
  id          uuid primary key default gen_random_uuid(),
  actor_id    uuid references public.profiles(id) on delete set null,
  library_id  uuid references public.libraries(id) on delete set null,
  action      text not null,
  table_name  text,
  record_id   text,
  metadata    jsonb,
  created_at  timestamptz not null default now()
);

create index if not exists audit_logs_library_created_idx on public.audit_logs(library_id, created_at desc);
create index if not exists audit_logs_actor_idx on public.audit_logs(actor_id, created_at desc);
create index if not exists audit_logs_action_idx on public.audit_logs(action);
