-- ============================================================================
-- Migration 2: Triggers
--   * set_updated_at on every mutable table
--   * profiles_prevent_self_escalation (with allow-list fix from ?7.4)
--   * profiles_set_access_code on member approval
--   * audit_log triggers on sensitive tables
-- ============================================================================

-- ----------------------------------------------------------------------------
-- updated_at maintenance
-- ----------------------------------------------------------------------------
create or replace function public.tg_set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_libraries_updated_at on public.libraries;
create trigger trg_libraries_updated_at before update on public.libraries
  for each row execute function public.tg_set_updated_at();

drop trigger if exists trg_profiles_updated_at on public.profiles;
create trigger trg_profiles_updated_at before update on public.profiles
  for each row execute function public.tg_set_updated_at();

drop trigger if exists trg_catalog_items_updated_at on public.catalog_items;
create trigger trg_catalog_items_updated_at before update on public.catalog_items
  for each row execute function public.tg_set_updated_at();

drop trigger if exists trg_library_items_updated_at on public.library_items;
create trigger trg_library_items_updated_at before update on public.library_items
  for each row execute function public.tg_set_updated_at();

drop trigger if exists trg_copies_updated_at on public.copies;
create trigger trg_copies_updated_at before update on public.copies
  for each row execute function public.tg_set_updated_at();

-- ----------------------------------------------------------------------------
-- Anti-escalation trigger (?7.4 fix)
-- A user cannot change their own role / library / status / membership-officer flag.
-- The trigger allows changes when executed by privileged DB roles (postgres,
-- service_role) so SQL editor sessions and edge functions still work.
-- ----------------------------------------------------------------------------

create or replace function public.tg_profiles_prevent_self_escalation()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_session_user text := current_user;
begin
  if v_session_user in ('postgres', 'service_role', 'supabase_admin') then
    return new;
  end if;

  if auth.uid() is null then
    -- Should not happen via PostgREST without service-role; deny to be safe.
    raise exception 'Unauthenticated profile update is not permitted';
  end if;

  if old.user_id = auth.uid() then
    if new.role <> old.role then
      raise exception 'You cannot change your own role';
    end if;
    if coalesce(new.library_id::text, '') <> coalesce(old.library_id::text, '') then
      raise exception 'You cannot change your own library assignment';
    end if;
    if new.status <> old.status then
      raise exception 'You cannot change your own account status';
    end if;
    if new.is_membership_officer <> old.is_membership_officer then
      raise exception 'You cannot change your own membership-officer flag';
    end if;
    if new.access_code is distinct from old.access_code then
      raise exception 'You cannot change your own access code';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_profiles_prevent_self_escalation on public.profiles;
create trigger trg_profiles_prevent_self_escalation
  before update on public.profiles
  for each row execute function public.tg_profiles_prevent_self_escalation();

-- ----------------------------------------------------------------------------
-- Auto-generate access_code when a member transitions to status=1 (?6.4)
-- ----------------------------------------------------------------------------

create or replace function public.tg_profiles_set_access_code()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.role = 'member' and new.status = 1 and new.access_code is null then
    new.access_code := public.generate_access_code();
  end if;
  return new;
end;
$$;

drop trigger if exists trg_profiles_set_access_code on public.profiles;
create trigger trg_profiles_set_access_code
  before insert or update on public.profiles
  for each row execute function public.tg_profiles_set_access_code();

-- ----------------------------------------------------------------------------
-- Audit log triggers on sensitive tables.
-- These act as a safety net in case an edge function forgets to log.
-- They run in security definer so they always have access to write logs.
-- ----------------------------------------------------------------------------

create or replace function public.tg_audit_log()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_actor   uuid;
  v_lib     uuid;
  v_record  text;
  v_meta    jsonb;
  v_action  text;
begin
  v_actor := public.user_profile_id();

  v_action := tg_op || '_' || tg_table_name;

  -- Use jsonb projections so PL/pgSQL doesn't try to resolve column names that
  -- only exist on a subset of the audited tables (e.g. libraries has no
  -- library_id column, profiles has no id->library mapping, etc.).
  if tg_op = 'DELETE' then
    v_record := (to_jsonb(old)->>'id');
    v_lib    := case
      when tg_table_name = 'profiles'  then nullif(to_jsonb(old)->>'library_id', '')::uuid
      when tg_table_name = 'libraries' then nullif(to_jsonb(old)->>'id', '')::uuid
      else null
    end;
    v_meta := jsonb_build_object('old', to_jsonb(old));
  else
    v_record := (to_jsonb(new)->>'id');
    v_lib    := case
      when tg_table_name = 'profiles'  then nullif(to_jsonb(new)->>'library_id', '')::uuid
      when tg_table_name = 'libraries' then nullif(to_jsonb(new)->>'id', '')::uuid
      else null
    end;
    v_meta := case when tg_op = 'UPDATE'
                   then jsonb_build_object('old', to_jsonb(old), 'new', to_jsonb(new))
                   else jsonb_build_object('new', to_jsonb(new))
              end;
  end if;

  insert into public.audit_logs(actor_id, library_id, action, table_name, record_id, metadata)
  values (v_actor, v_lib, v_action, tg_table_name, v_record, v_meta);

  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

drop trigger if exists trg_audit_libraries on public.libraries;
create trigger trg_audit_libraries
  after insert or update or delete on public.libraries
  for each row execute function public.tg_audit_log();

drop trigger if exists trg_audit_profiles on public.profiles;
create trigger trg_audit_profiles
  after insert or update or delete on public.profiles
  for each row execute function public.tg_audit_log();

drop trigger if exists trg_audit_membership_requests on public.membership_requests;
create trigger trg_audit_membership_requests
  after insert or update or delete on public.membership_requests
  for each row execute function public.tg_audit_log();

drop trigger if exists trg_audit_borrow_transactions on public.borrow_transactions;
create trigger trg_audit_borrow_transactions
  after insert or update or delete on public.borrow_transactions
  for each row execute function public.tg_audit_log();

drop trigger if exists trg_audit_staff_invitations on public.staff_invitations;
create trigger trg_audit_staff_invitations
  after insert or update or delete on public.staff_invitations
  for each row execute function public.tg_audit_log();
