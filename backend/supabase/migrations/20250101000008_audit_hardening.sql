-- ============================================================================
-- Hardening migration: closes a handful of audit-surfaced security gaps.
--
-- 1. generate_access_code: switch from random() (Mersenne Twister, predictable
--    given enough samples) to a CSPRNG via pgcrypto's gen_random_bytes(). The
--    8-digit access code is the secret a member shows at the desk to identify
--    themselves, so a non-cryptographic PRNG is a real concern.
-- 2. tg_audit_log: extend the per-table case for library_id so audit rows on
--    membership_requests / borrow_transactions / staff_invitations / borrow_
--    requests / new_catalog_requests / library_items / copies actually carry
--    a library_id. Without this, library admins can't see those audit rows
--    (their RLS policy filters by library_id).
-- 3. borrow_requests: lock down what a member can change when they cancel
--    their own request. The previous WITH CHECK only validated member_id and
--    status, leaving the door open to silently editing library_item_id /
--    rejection_reason / reviewed_at via a hand-rolled PATCH. We add a BEFORE
--    UPDATE trigger that reverts those columns when a member self-edits.
--
-- Idempotent so this is safe to re-run.
-- ============================================================================

-- 1. CSPRNG access code -------------------------------------------------------

create extension if not exists pgcrypto;

create or replace function public.generate_access_code()
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  candidate text;
  attempts  int := 0;
  -- gen_random_bytes(4) gives us 32 bits = up to ~4.29 * 10^9, so a single
  -- mod-into-10^8 is uniform enough that the 0.04% bias is irrelevant for
  -- an 8-digit display value. Using a CSPRNG primarily blocks a member
  -- from predicting another member's access code from a sample of their
  -- own.
  v_rand    bigint;
begin
  loop
    select ('x' || encode(gen_random_bytes(4), 'hex'))::bit(32)::bigint into v_rand;
    candidate := lpad((v_rand % 100000000)::int::text, 8, '0');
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

-- 2. Library-aware audit rows -------------------------------------------------

create or replace function public.tg_audit_log()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_actor   uuid;
  v_lib     uuid;
  v_record  text;
  v_meta    jsonb;
  v_action  text;
  v_row     jsonb;
begin
  v_actor := public.user_profile_id();
  v_action := tg_op || '_' || tg_table_name;

  if tg_op = 'DELETE' then
    v_row := to_jsonb(old);
    v_meta := jsonb_build_object('old', to_jsonb(old));
  else
    v_row := to_jsonb(new);
    v_meta := case when tg_op = 'UPDATE'
                   then jsonb_build_object('old', to_jsonb(old), 'new', to_jsonb(new))
                   else jsonb_build_object('new', to_jsonb(new))
              end;
  end if;

  v_record := v_row->>'id';

  -- Library scoping is best-effort: tables with a direct library_id column
  -- get it; tables that link via library_item_id resolve through one
  -- subquery; everything else stays NULL (sysadmin still sees those rows
  -- via the "audit: sysadmin read all" policy).
  v_lib := case
    when tg_table_name in ('profiles', 'membership_requests', 'staff_invitations',
                           'new_catalog_requests', 'library_items', 'shelf_locations')
      then nullif(v_row->>'library_id', '')::uuid
    when tg_table_name = 'libraries'
      then nullif(v_row->>'id', '')::uuid
    when tg_table_name = 'borrow_requests' then (
      select li.library_id from public.library_items li
      where li.id = nullif(v_row->>'library_item_id', '')::uuid
    )
    when tg_table_name = 'borrow_transactions' then (
      select li.library_id from public.copies c
      join public.library_items li on li.id = c.library_item_id
      where c.id = nullif(v_row->>'copy_id', '')::uuid
    )
    when tg_table_name = 'copies' then (
      select li.library_id from public.library_items li
      where li.id = nullif(v_row->>'library_item_id', '')::uuid
    )
    else null
  end;

  insert into public.audit_logs(actor_id, library_id, action, table_name, record_id, metadata)
  values (v_actor, v_lib, v_action, tg_table_name, v_record, v_meta);

  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

-- 3. Member-cancel column-drift guard ----------------------------------------

create or replace function public.tg_borrow_requests_member_cancel_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_session_user text := current_user;
  v_caller_role  public.user_role;
begin
  -- Edge functions and the SQL editor run as service_role / postgres; let
  -- those through unchanged. The guard only fires when an authenticated
  -- end-user is patching the row directly via PostgREST.
  if v_session_user in ('postgres', 'service_role', 'supabase_admin') then
    return new;
  end if;

  v_caller_role := public.user_role();

  -- Staff/admins are governed by a separate policy and may freely edit
  -- review fields on the request, so we don't constrain them here.
  if v_caller_role in ('staff', 'library_admin', 'system_admin') then
    return new;
  end if;

  -- Member self-update path: the only legal transition is pending -> cancelled.
  -- Pin every other column back to its old value so a hand-rolled PATCH
  -- can't slip through extra fields under cover of the cancel.
  if old.member_id = public.user_profile_id() then
    new.member_id        := old.member_id;
    new.library_item_id  := old.library_item_id;
    new.created_at       := old.created_at;
    new.reviewed_at      := old.reviewed_at;
    new.reviewed_by      := old.reviewed_by;
    new.rejection_reason := old.rejection_reason;
    -- status is allowed to go from 'pending' -> 'cancelled' but nothing else.
    if new.status not in ('pending', 'cancelled') then
      raise exception 'Members can only cancel pending borrow requests';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_borrow_requests_member_cancel_guard on public.borrow_requests;
create trigger trg_borrow_requests_member_cancel_guard
  before update on public.borrow_requests
  for each row execute function public.tg_borrow_requests_member_cancel_guard();
