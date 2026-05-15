-- ============================================================================
-- Migration: verify-email-otp Postgres RPC
--
-- Background
-- ----------
-- The original verify path lived in the `verify-email-otp` Supabase Edge
-- Function (Deno) under backend/supabase/functions/verify-email-otp/index.ts.
-- On the Supabase free tier, that function frequently cold-started for 30+
-- seconds and tripped the front-end's 60s VERIFY_TIMEOUT_MS, causing the
-- 6-digit code to expire (10-minute TTL) before the user could successfully
-- sign in. The Edge Function logic was not the bottleneck — container
-- start-up was — so moving the work into Postgres (always warm, single
-- round-trip via PostgREST) eliminates the failure mode without changing
-- the user-visible flow.
--
-- This migration mirrors the verify branch of
-- backend/supabase/functions/verify-email-otp/index.ts (the JWT decode there
-- is replaced by auth.uid(); HMAC, candidate scan, attempt-decrement,
-- consume + mfa_passed_until promotion, and audit insert all behave the
-- same).
--
-- The send branch (`request-email-otp`) is intentionally left untouched: it
-- still issues the SMTP email via denomailer.
--
-- One-time setup per environment (NOT performed by this migration — the
-- secret must not live in source control). The RPC reads from Supabase
-- Vault (the only sanctioned way to store secrets on hosted Supabase that
-- the dashboard's restricted `postgres` role can populate; ALTER DATABASE
-- ... SET requires real superuser, which hosted Supabase no longer grants).
-- Pick the same value as the Edge Function's OTP_SIGNING_SECRET env var
-- and run, idempotently, in the SQL editor:
--
--     do $$
--     declare v_id uuid;
--     begin
--       select id into v_id from vault.secrets where name = 'app_otp_signing_secret';
--       if v_id is null then
--         perform vault.create_secret('<hex>', 'app_otp_signing_secret',
--                                     'HMAC key for verify_email_otp RPC');
--       else
--         perform vault.update_secret(v_id, '<hex>');
--       end if;
--     end$$;
--
-- Or use the helper: `npm run configure-otp-secret` (prints the block above
-- with the value from backend/.env already substituted).
--
-- Until the vault secret exists the RPC raises "OTP signing secret is not
-- configured." and verification will not succeed; run the block in every
-- environment (local, staging, prod) before deploying this migration.
-- ============================================================================

create or replace function public.verify_email_otp(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_user_id        uuid := auth.uid();
  v_now            timestamptz := now();
  v_secret         text;
  v_submitted_hash text;
  v_matched_id     uuid;
  v_passed_until   timestamptz;
  v_profile_id     uuid;
  v_library_id     uuid;
  v_total_pending  int;
  v_decremented    int;
  v_min_remaining  int;
begin
  -- 1. Caller identity. The PostgREST JWT context populates auth.uid();
  --    no Authorization header parsing needed (one of the things that
  --    made the old Edge Function pay round-trip cost on every call).
  if v_user_id is null then
    raise exception 'Missing or expired session.' using errcode = '28000';
  end if;

  -- 2. Shape check, identical to the Zod schema in the Edge Function.
  if p_code is null or p_code !~ '^\d{6}$' then
    raise exception 'Code must be 6 digits.' using errcode = '22023';
  end if;

  -- 3. Hashing key, fetched from Supabase Vault (vault.decrypted_secrets is
  --    a security-definer view that decrypts on read). We use Vault rather
  --    than a custom GUC because hosted Supabase's `postgres` role lacks
  --    superuser, so `alter database ... set` raises 42501 from the SQL
  --    editor. Vault is the only path that the dashboard role can populate.
  --    The select is fast (one indexed lookup; the view internally calls
  --    pgsodium for AEAD decryption) and runs once per verify call.
  select decrypted_secret
    into v_secret
    from vault.decrypted_secrets
   where name = 'app_otp_signing_secret'
   limit 1;
  if v_secret is null or length(v_secret) < 32 then
    raise exception 'OTP signing secret is not configured.' using errcode = '42501';
  end if;

  -- 4. HMAC-SHA256 of the submitted code with the same key the Edge Function
  --    used. JS's crypto.subtle.sign('HMAC', utf8(secret), utf8(code)) and
  --    pgcrypto's hmac() over UTF-8-encoded bytea inputs produce identical
  --    bytes (RFC 2104), so the hex strings match the rows
  --    request-email-otp wrote.
  v_submitted_hash := encode(
    extensions.hmac(convert_to(p_code, 'UTF8'), convert_to(v_secret, 'UTF8'), 'sha256'),
    'hex'
  );

  -- 5. Look for a still-valid, still-guessable row whose hash matches.
  --    (One statement instead of "select all candidates, scan in app code"
  --    that the Edge Function had to do because Deno can't do constant-time
  --    DB lookups — a SQL equality compare leaks no more about the secret
  --    than the hash function itself.)
  select id
    into v_matched_id
    from public.auth_email_otps
   where user_id = v_user_id
     and purpose = 'login_mfa'
     and consumed_at is null
     and expires_at > v_now
     and attempts_remaining > 0
     and code_hash = v_submitted_hash
   order by created_at desc
   limit 1;

  -- ---------------------------------------------------------------------
  -- Miss path: distinguish "no code in flight" / "wrong code" / "locked".
  -- Same three error shapes the Edge Function returned (404 / 400 / 429),
  -- collapsed onto exception messages because PostgREST surfaces them
  -- verbatim in error.message and the front-end already only reads the
  -- message string (no consumer of attempts_remaining in JSON).
  -- ---------------------------------------------------------------------
  if v_matched_id is null then
    select count(*)
      into v_total_pending
      from public.auth_email_otps
     where user_id = v_user_id
       and purpose = 'login_mfa'
       and consumed_at is null
       and expires_at > v_now;

    if v_total_pending = 0 then
      raise exception 'No pending code. Please request a new one.' using errcode = '02000';
    end if;

    update public.auth_email_otps
       set attempts_remaining = attempts_remaining - 1
     where user_id = v_user_id
       and purpose = 'login_mfa'
       and consumed_at is null
       and expires_at > v_now
       and attempts_remaining > 0;
    get diagnostics v_decremented = row_count;

    if v_decremented = 0 then
      raise exception 'Too many incorrect attempts. Please request a new code.'
        using errcode = '23514';
    end if;

    select min(attempts_remaining)
      into v_min_remaining
      from public.auth_email_otps
     where user_id = v_user_id
       and purpose = 'login_mfa'
       and consumed_at is null
       and expires_at > v_now;

    raise exception 'Incorrect code. % attempt(s) remaining.', coalesce(v_min_remaining, 0)
      using errcode = '22023';
  end if;

  -- ---------------------------------------------------------------------
  -- Hit path: consume every still-pending sibling so the user's inbox has
  -- at most one usable code at any moment, then promote the AAL1 session
  -- with an 8-hour MFA window.
  --
  -- The mfa_passed_until UPDATE goes through tg_profiles_prevent_self_
  -- escalation (defined in 20250101000006_email_otp_mfa.sql). That trigger
  -- short-circuits when current_user is one of postgres / service_role /
  -- supabase_admin — which is exactly the role this SECURITY DEFINER
  -- function runs as — so the write succeeds.
  -- ---------------------------------------------------------------------
  v_passed_until := v_now + interval '8 hours';

  update public.auth_email_otps
     set consumed_at = v_now
   where user_id = v_user_id
     and purpose = 'login_mfa'
     and consumed_at is null;

  update public.profiles
     set mfa_passed_until = v_passed_until
   where user_id = v_user_id
   returning id, library_id into v_profile_id, v_library_id;

  -- 6. Best-effort audit. The trg_audit_profiles trigger on profiles
  --    already records the mfa_passed_until UPDATE, so this explicit row
  --    is just a nice-to-have for action='mfa_email_passed' lookups.
  --    Swallow any failure so a downstream audit_logs problem can never
  --    fail the user-visible verify.
  begin
    insert into public.audit_logs (actor_id, library_id, action, table_name, record_id, metadata)
    values (
      v_profile_id,
      v_library_id,
      'mfa_email_passed',
      'auth_email_otps',
      v_matched_id::text,
      jsonb_build_object('until', v_passed_until)
    );
  exception when others then
    null;
  end;

  return jsonb_build_object(
    'success', true,
    'mfa_passed_until', v_passed_until
  );
end;
$$;

comment on function public.verify_email_otp(text) is
  'Verifies a 6-digit email OTP for the calling user, consumes pending '
  'codes on success, and promotes profiles.mfa_passed_until by 8 h. '
  'Replaces the verify-email-otp Edge Function to avoid Supabase Edge '
  'cold-start latency. Requires a Supabase Vault secret named '
  '''app_otp_signing_secret'' whose value matches the request-email-otp '
  'Edge Function''s OTP_SIGNING_SECRET env var.';

revoke all on function public.verify_email_otp(text) from public, anon;
grant execute on function public.verify_email_otp(text) to authenticated;
