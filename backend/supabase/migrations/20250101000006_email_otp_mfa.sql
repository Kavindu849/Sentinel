-- ============================================================================
-- Migration 6: Email-OTP MFA
--
-- Replaces the previous TOTP / authenticator-app MFA with a custom email-OTP
-- flow. The interim report only mandates "MFA" generically (s.1.3) and lists
-- email as an external service (s.3.3); email OTP satisfies the requirement
-- and is significantly more accessible to non-technical library users.
--
-- Components added here:
--   1. public.auth_email_otps     — short-lived hashed codes, one row per send
--   2. profiles.mfa_passed_until  — when in the future, the AAL1 session has
--                                   passed email OTP and may access /app/*
--   3. public.mfa_passed()        — RLS helper, available for future hardening
--   4. trigger guard              — block self-writes to mfa_passed_until so
--                                   users cannot bypass MFA from the client
--   5. RLS                        — users may read/toggle mfa_enabled on their
--                                   own profile (already covered by existing
--                                   "profiles: update own (limited)" policy);
--                                   auth_email_otps is service-role-only
--   6. cleanup                    — drop any leftover TOTP factors and reset
--                                   mfa_enabled, since we no longer support
--                                   the old enrolment path
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Table: auth_email_otps
-- ----------------------------------------------------------------------------

create table if not exists public.auth_email_otps (
  id                  uuid primary key default gen_random_uuid(),
  user_id             uuid not null references auth.users(id) on delete cascade,
  code_hash           text not null,                              -- HMAC-SHA256(code, OTP_SIGNING_SECRET)
  purpose             text not null check (purpose in ('login_mfa')),
  expires_at          timestamptz not null,
  attempts_remaining  smallint not null default 5,
  consumed_at         timestamptz,
  created_at          timestamptz not null default now()
);

-- Lookup is always "latest non-consumed for this user/purpose"; this index
-- keeps that fast even with many historical rows.
create index if not exists auth_email_otps_user_lookup
  on public.auth_email_otps (user_id, purpose, expires_at desc);

alter table public.auth_email_otps enable row level security;

-- No client-facing policies: only the service role (used by the edge
-- functions) may read or write. The default deny under RLS handles this.
drop policy if exists "auth_email_otps: deny all" on public.auth_email_otps;

-- ----------------------------------------------------------------------------
-- 2. Column: profiles.mfa_passed_until
-- ----------------------------------------------------------------------------

alter table public.profiles
  add column if not exists mfa_passed_until timestamptz;

comment on column public.profiles.mfa_passed_until is
  'When in the future, the user has passed email-OTP MFA recently and may '
  'access /app/* without re-verifying. Set only by verify-email-otp edge '
  'function via service role; the anti-tamper trigger blocks direct writes.';

-- ----------------------------------------------------------------------------
-- 3. Helper: public.mfa_passed()
-- ----------------------------------------------------------------------------

create or replace function public.mfa_passed()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select mfa_passed_until > now()
       from public.profiles
      where user_id = auth.uid()
      limit 1),
    false
  );
$$;

revoke all on function public.mfa_passed() from public;
grant execute on function public.mfa_passed() to authenticated, anon, service_role;

-- ----------------------------------------------------------------------------
-- 4. Anti-tamper: block self-writes to mfa_passed_until
--
-- Reuse the existing tg_profiles_prevent_self_escalation function: extend it
-- so a non-privileged session cannot bump its own MFA window. Service role
-- (used by verify-email-otp) is exempt, same as the other escalation checks.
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
    if new.mfa_passed_until is distinct from old.mfa_passed_until then
      raise exception 'mfa_passed_until is set by the server and cannot be changed directly';
    end if;
  end if;

  return new;
end;
$$;

-- ----------------------------------------------------------------------------
-- 5. Cleanup: remove leftover TOTP factors and reset mfa_enabled
--
-- The previous TOTP enrolment is no longer supported by the UI. Wipe any
-- factors so listFactors() returns empty for everyone, and reset mfa_enabled
-- so users explicitly opt back in via the new email-OTP toggle.
-- ----------------------------------------------------------------------------

delete from auth.mfa_factors;

update public.profiles
   set mfa_enabled = false,
       mfa_passed_until = null
 where mfa_enabled is true
    or mfa_passed_until is not null;
