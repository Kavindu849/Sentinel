-- ============================================================================
-- Migration 3: Row-Level Security policies
-- One policy block per table. Helpers from migration 1 keep these short.
-- Mapping back to ?5.1 / ?5.3 / ?6.4:
--   * Guests:  read-only access to libraries, materials, subjects, catalog_items,
--              library_items, copies (so the public catalog works without auth)
--   * Members: see own profile, own borrow_requests / borrow_transactions /
--              new_catalog_requests; insert their own borrow + suggestion rows
--   * Staff:   manage catalog within own library, review borrow requests, etc.
--   * Lib admin: manage staff in own library; everything staff can do
--   * Sysadmin: bypass for everything
-- ============================================================================

-- Enable RLS everywhere
alter table public.libraries           enable row level security;
alter table public.profiles            enable row level security;
alter table public.materials           enable row level security;
alter table public.subjects            enable row level security;
alter table public.shelf_locations     enable row level security;
alter table public.catalog_items       enable row level security;
alter table public.library_items       enable row level security;
alter table public.copies              enable row level security;
alter table public.membership_requests enable row level security;
alter table public.borrow_requests     enable row level security;
alter table public.borrow_transactions enable row level security;
alter table public.new_catalog_requests enable row level security;
alter table public.staff_invitations   enable row level security;
alter table public.audit_logs          enable row level security;

-- ============================================================================
-- libraries
-- ============================================================================
drop policy if exists "libraries: public read" on public.libraries;
create policy "libraries: public read"
  on public.libraries for select to anon, authenticated
  using (true);

drop policy if exists "libraries: sysadmin all" on public.libraries;
create policy "libraries: sysadmin all"
  on public.libraries for all to authenticated
  using (public.is_sysadmin())
  with check (public.is_sysadmin());

drop policy if exists "libraries: library_admin update own" on public.libraries;
create policy "libraries: library_admin update own"
  on public.libraries for update to authenticated
  using (public.is_library_admin_of(id))
  with check (public.is_library_admin_of(id));

-- ============================================================================
-- profiles
-- ============================================================================
drop policy if exists "profiles: read own" on public.profiles;
create policy "profiles: read own"
  on public.profiles for select to authenticated
  using (user_id = auth.uid());

drop policy if exists "profiles: read same library" on public.profiles;
create policy "profiles: read same library"
  on public.profiles for select to authenticated
  using (
    public.is_sysadmin()
    or (public.user_role() in ('staff','library_admin')
        and library_id = public.user_library_id())
  );

drop policy if exists "profiles: update own (limited)" on public.profiles;
create policy "profiles: update own (limited)"
  on public.profiles for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
-- The anti-escalation trigger blocks role/library/status/officer changes.

drop policy if exists "profiles: library_admin update in library" on public.profiles;
create policy "profiles: library_admin update in library"
  on public.profiles for update to authenticated
  using (public.is_library_admin_of(library_id))
  with check (public.is_library_admin_of(library_id));

drop policy if exists "profiles: sysadmin all" on public.profiles;
create policy "profiles: sysadmin all"
  on public.profiles for all to authenticated
  using (public.is_sysadmin())
  with check (public.is_sysadmin());

-- ============================================================================
-- materials, subjects: public read, sysadmin write
-- ============================================================================
drop policy if exists "materials: public read" on public.materials;
create policy "materials: public read"
  on public.materials for select to anon, authenticated using (true);

drop policy if exists "materials: sysadmin write" on public.materials;
create policy "materials: sysadmin write"
  on public.materials for all to authenticated
  using (public.is_sysadmin()) with check (public.is_sysadmin());

drop policy if exists "subjects: public read" on public.subjects;
create policy "subjects: public read"
  on public.subjects for select to anon, authenticated using (true);

drop policy if exists "subjects: sysadmin write" on public.subjects;
create policy "subjects: sysadmin write"
  on public.subjects for all to authenticated
  using (public.is_sysadmin()) with check (public.is_sysadmin());

-- ============================================================================
-- shelf_locations
-- ============================================================================
drop policy if exists "shelf: public read" on public.shelf_locations;
create policy "shelf: public read"
  on public.shelf_locations for select to anon, authenticated using (true);

drop policy if exists "shelf: staff write own library" on public.shelf_locations;
create policy "shelf: staff write own library"
  on public.shelf_locations for all to authenticated
  using (public.is_staff_of(library_id) or public.is_sysadmin())
  with check (public.is_staff_of(library_id) or public.is_sysadmin());

-- ============================================================================
-- catalog_items: public read; staff/sysadmin write
-- ============================================================================
drop policy if exists "catalog: public read" on public.catalog_items;
create policy "catalog: public read"
  on public.catalog_items for select to anon, authenticated using (true);

drop policy if exists "catalog: staff insert" on public.catalog_items;
create policy "catalog: staff insert"
  on public.catalog_items for insert to authenticated
  with check (public.user_role() in ('staff','library_admin','system_admin'));

drop policy if exists "catalog: staff update" on public.catalog_items;
create policy "catalog: staff update"
  on public.catalog_items for update to authenticated
  using (public.user_role() in ('staff','library_admin','system_admin'))
  with check (public.user_role() in ('staff','library_admin','system_admin'));

drop policy if exists "catalog: sysadmin delete" on public.catalog_items;
create policy "catalog: sysadmin delete"
  on public.catalog_items for delete to authenticated
  using (public.is_sysadmin());

-- ============================================================================
-- library_items: public read; staff write within own library
-- ============================================================================
drop policy if exists "library_items: public read" on public.library_items;
create policy "library_items: public read"
  on public.library_items for select to anon, authenticated using (true);

drop policy if exists "library_items: staff write own" on public.library_items;
create policy "library_items: staff write own"
  on public.library_items for all to authenticated
  using (public.is_staff_of(library_id) or public.is_sysadmin())
  with check (public.is_staff_of(library_id) or public.is_sysadmin());

-- ============================================================================
-- copies: public read; staff write within own library (via library_items)
-- ============================================================================
drop policy if exists "copies: public read" on public.copies;
create policy "copies: public read"
  on public.copies for select to anon, authenticated using (true);

drop policy if exists "copies: staff write own library" on public.copies;
create policy "copies: staff write own library"
  on public.copies for all to authenticated
  using (
    exists (
      select 1 from public.library_items li
      where li.id = library_item_id
        and (public.is_staff_of(li.library_id) or public.is_sysadmin())
    )
  )
  with check (
    exists (
      select 1 from public.library_items li
      where li.id = library_item_id
        and (public.is_staff_of(li.library_id) or public.is_sysadmin())
    )
  );

-- ============================================================================
-- membership_requests: applicant inserts; officer reads / updates in own lib
-- ============================================================================
drop policy if exists "membership: applicant read own" on public.membership_requests;
create policy "membership: applicant read own"
  on public.membership_requests for select to authenticated
  using (applicant_user_id = auth.uid());

drop policy if exists "membership: officer read in lib" on public.membership_requests;
create policy "membership: officer read in lib"
  on public.membership_requests for select to authenticated
  using (
    public.is_sysadmin()
    or public.is_membership_officer_of(library_id)
    or public.is_library_admin_of(library_id)
  );

drop policy if exists "membership: officer update in lib" on public.membership_requests;
create policy "membership: officer update in lib"
  on public.membership_requests for update to authenticated
  using (
    public.is_sysadmin()
    or public.is_membership_officer_of(library_id)
    or public.is_library_admin_of(library_id)
  )
  with check (
    public.is_sysadmin()
    or public.is_membership_officer_of(library_id)
    or public.is_library_admin_of(library_id)
  );
-- inserts happen via edge function with service_role; no insert policy here.

-- ============================================================================
-- borrow_requests
-- ============================================================================
drop policy if exists "borrow_req: member read own" on public.borrow_requests;
create policy "borrow_req: member read own"
  on public.borrow_requests for select to authenticated
  using (member_id = public.user_profile_id());

drop policy if exists "borrow_req: staff read in lib" on public.borrow_requests;
create policy "borrow_req: staff read in lib"
  on public.borrow_requests for select to authenticated
  using (
    public.is_sysadmin()
    or exists (
      select 1 from public.library_items li
      where li.id = library_item_id
        and public.is_staff_of(li.library_id)
    )
  );

drop policy if exists "borrow_req: member insert own" on public.borrow_requests;
create policy "borrow_req: member insert own"
  on public.borrow_requests for insert to authenticated
  with check (
    member_id = public.user_profile_id()
    and public.is_active()
    and public.user_role() = 'member'
  );

drop policy if exists "borrow_req: member cancel own" on public.borrow_requests;
create policy "borrow_req: member cancel own"
  on public.borrow_requests for update to authenticated
  using (member_id = public.user_profile_id() and status = 'pending')
  with check (member_id = public.user_profile_id() and status in ('pending','cancelled'));

drop policy if exists "borrow_req: staff manage in lib" on public.borrow_requests;
create policy "borrow_req: staff manage in lib"
  on public.borrow_requests for update to authenticated
  using (
    public.is_sysadmin()
    or exists (
      select 1 from public.library_items li
      where li.id = library_item_id
        and public.is_staff_of(li.library_id)
    )
  )
  with check (
    public.is_sysadmin()
    or exists (
      select 1 from public.library_items li
      where li.id = library_item_id
        and public.is_staff_of(li.library_id)
    )
  );

-- ============================================================================
-- borrow_transactions: writes via edge function, reads scoped to member/staff
-- ============================================================================
drop policy if exists "borrow_tx: member read own" on public.borrow_transactions;
create policy "borrow_tx: member read own"
  on public.borrow_transactions for select to authenticated
  using (member_id = public.user_profile_id());

drop policy if exists "borrow_tx: staff read in lib" on public.borrow_transactions;
create policy "borrow_tx: staff read in lib"
  on public.borrow_transactions for select to authenticated
  using (
    public.is_sysadmin()
    or exists (
      select 1 from public.copies c
      join public.library_items li on li.id = c.library_item_id
      where c.id = copy_id
        and public.is_staff_of(li.library_id)
    )
  );

-- ============================================================================
-- new_catalog_requests
-- ============================================================================
drop policy if exists "new_cat: member read own" on public.new_catalog_requests;
create policy "new_cat: member read own"
  on public.new_catalog_requests for select to authenticated
  using (member_id = public.user_profile_id());

drop policy if exists "new_cat: staff read in lib" on public.new_catalog_requests;
create policy "new_cat: staff read in lib"
  on public.new_catalog_requests for select to authenticated
  using (public.is_sysadmin() or public.is_staff_of(library_id));

drop policy if exists "new_cat: member insert own" on public.new_catalog_requests;
create policy "new_cat: member insert own"
  on public.new_catalog_requests for insert to authenticated
  with check (
    member_id = public.user_profile_id()
    and public.is_active()
    and library_id = public.user_library_id()
  );

drop policy if exists "new_cat: staff update in lib" on public.new_catalog_requests;
create policy "new_cat: staff update in lib"
  on public.new_catalog_requests for update to authenticated
  using (public.is_sysadmin() or public.is_staff_of(library_id))
  with check (public.is_sysadmin() or public.is_staff_of(library_id));

-- ============================================================================
-- staff_invitations: managed via edge function only; staff/admin can read theirs
-- ============================================================================
drop policy if exists "invite: admin read in lib" on public.staff_invitations;
create policy "invite: admin read in lib"
  on public.staff_invitations for select to authenticated
  using (public.is_sysadmin() or public.is_library_admin_of(library_id));

-- ============================================================================
-- audit_logs: read-only for staff/admin scoped to their library, sysadmin sees all
-- ============================================================================
drop policy if exists "audit: sysadmin read all" on public.audit_logs;
create policy "audit: sysadmin read all"
  on public.audit_logs for select to authenticated
  using (public.is_sysadmin());

drop policy if exists "audit: lib admin read own lib" on public.audit_logs;
create policy "audit: lib admin read own lib"
  on public.audit_logs for select to authenticated
  using (public.is_library_admin_of(library_id));
