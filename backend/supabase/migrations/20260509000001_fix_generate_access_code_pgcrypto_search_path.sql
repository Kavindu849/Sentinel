-- ============================================================================
-- Hotfix: generate_access_code() couldn't find gen_random_bytes() on hosted
-- Supabase.
--
-- Symptom (surfaced during membership-approval testing):
--   ERROR:  function gen_random_bytes(integer) does not exist
--   HINT:   No function matches the given name and argument types.
--   CONTEXT: PL/pgSQL function public.generate_access_code()
--
-- Root cause
-- ----------
-- The previous version of this function (defined in
-- 20250101000008_audit_hardening.sql) declared `set search_path = public` and
-- then called `gen_random_bytes(4)` unqualified. On a self-hosted local
-- Supabase, pgcrypto's functions sometimes land in `public`, masking the bug.
-- On hosted Supabase pgcrypto lives exclusively in the `extensions` schema,
-- so the unqualified lookup fails and every access-code generation
-- (membership approval, admin-side member create, etc.) errors out.
--
-- Fix
-- ---
-- 1. Add `extensions` to the function's search_path so any other future
--    pgcrypto reference works without qualification.
-- 2. Schema-qualify the gen_random_bytes() call as `extensions.gen_random_bytes`
--    so the function is robust even if a future migration tightens the
--    search_path again. Belt-and-suspenders.
--
-- This migration only re-issues the function body; the original `create
-- extension if not exists pgcrypto` from the audit-hardening migration
-- remains valid (extensions are cluster-wide; the schema location doesn't
-- change with a re-run).
--
-- Idempotent. Safe to re-apply.
-- ============================================================================

create or replace function public.generate_access_code()
returns text
language plpgsql
security definer
set search_path = public, extensions, pg_temp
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
    select ('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint
      into v_rand;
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

comment on function public.generate_access_code() is
  'Returns an unused 8-digit member access code from a CSPRNG (pgcrypto). '
  'Uses extensions.gen_random_bytes explicitly so it works on hosted Supabase '
  'where pgcrypto lives in the extensions schema (not public).';
