-- ============================================================================
-- Migration 1: Helper auth functions used by RLS
-- These satisfy the ?7.4 challenge "RLS too restrictive" by giving policies
-- a single, easily testable surface to call.
-- ============================================================================

-- Returns the calling user's role, or null if no profile exists.
create or replace function public.user_role()
returns public.user_role
language sql
stable
security definer
set search_path = public
as $$
  select role from public.profiles where user_id = auth.uid();
$$;

-- Returns the calling user's profile id, or null.
create or replace function public.user_profile_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select id from public.profiles where user_id = auth.uid();
$$;

-- Returns the calling user's library_id, or null.
create or replace function public.user_library_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select library_id from public.profiles where user_id = auth.uid();
$$;

create or replace function public.is_active()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select status = 1 from public.profiles where user_id = auth.uid()), false);
$$;

create or replace function public.is_sysadmin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.user_role() = 'system_admin', false);
$$;

create or replace function public.is_library_admin_of(p_library_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    public.user_role() = 'library_admin' and public.user_library_id() = p_library_id,
    false
  );
$$;

create or replace function public.is_staff_of(p_library_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    public.user_role() in ('staff', 'library_admin') and public.user_library_id() = p_library_id,
    false
  );
$$;

create or replace function public.is_membership_officer_of(p_library_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select is_membership_officer
       from public.profiles
       where user_id = auth.uid()
         and library_id = p_library_id
         and role in ('staff', 'library_admin')),
    false
  );
$$;

-- A member-of-this-library check: used to scope new_catalog_requests etc.
create or replace function public.is_member_of(p_library_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    public.user_role() = 'member' and public.user_library_id() = p_library_id,
    false
  );
$$;

-- Generates a unique 8-digit numeric library access code (?6.4).
-- Retries up to 5 times on collision.
create or replace function public.generate_access_code()
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  candidate text;
  attempts  int := 0;
begin
  loop
    candidate := lpad((floor(random() * 100000000))::int::text, 8, '0');
    perform 1 from public.profiles where access_code = candidate;
    if not found then
      return candidate;
    end if;
    attempts := attempts + 1;
    if attempts >= 5 then
      raise exception 'Could not generate unique access code after % attempts', attempts;
    end if;
  end loop;
end;
$$;

-- Convenience: write to audit_logs with the calling user as actor
-- (used by edge functions that already authenticated the caller).
create or replace function public.write_audit_log(
  p_action     text,
  p_table_name text,
  p_record_id  text,
  p_library_id uuid default null,
  p_metadata   jsonb default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid;
  v_id    uuid;
begin
  v_actor := public.user_profile_id();
  insert into public.audit_logs (actor_id, library_id, action, table_name, record_id, metadata)
  values (v_actor, p_library_id, p_action, p_table_name, p_record_id, p_metadata)
  returning id into v_id;
  return v_id;
end;
$$;
