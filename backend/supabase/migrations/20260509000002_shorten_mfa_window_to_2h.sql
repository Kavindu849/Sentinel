-- ============================================================================
-- Tighten the email-OTP MFA promotion window from 8 hours to 2 hours.
--
-- Rationale
-- ---------
-- The original window (set in 20260509000000_email_otp_verify_rpc.sql) traded
-- security for convenience: a stolen laptop / cookie jar could re-use the
-- AAL2 status for the rest of the work day without re-prompting. A shared
-- public/library terminal makes that trade-off particularly bad.
--
-- 2 hours keeps a single uninterrupted session smooth (most users finish
-- their tasks well within that window) while bounding the blast radius of
-- a session-token compromise to a much shorter interval.
--
-- This migration only changes the duration `verify_email_otp` sets on
-- `profiles.mfa_passed_until`. Everything else (HMAC verification, attempt
-- decrement, audit row, error shapes) is unchanged from the original
-- migration, so RequireAuth's gate logic (`mfa_passed_until > now()`)
-- and all UI surfaces that read the column continue to work without any
-- code change.
--
-- Already-issued promotions are NOT shortened retroactively; if you need
-- to invalidate them too, run:
--   update public.profiles set mfa_passed_until = null
--   where mfa_passed_until > now() + interval '2 hours';
--
-- Idempotent. Safe to re-apply.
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
  if v_user_id is null then
    raise exception 'Missing or expired session.' using errcode = '28000';
  end if;

  if p_code is null or p_code !~ '^\d{6}$' then
    raise exception 'Code must be 6 digits.' using errcode = '22023';
  end if;

  select decrypted_secret
    into v_secret
    from vault.decrypted_secrets
   where name = 'app_otp_signing_secret'
   limit 1;
  if v_secret is null or length(v_secret) < 32 then
    raise exception 'OTP signing secret is not configured.' using errcode = '42501';
  end if;

  v_submitted_hash := encode(
    extensions.hmac(convert_to(p_code, 'UTF8'), convert_to(v_secret, 'UTF8'), 'sha256'),
    'hex'
  );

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
  -- Hit path: tightened from 8 hours to 2 hours. The shorter window means
  -- a captured session token can only be re-used at AAL2 for at most 2 h
  -- before the user is forced through the email-OTP loop again.
  -- ---------------------------------------------------------------------
  v_passed_until := v_now + interval '2 hours';

  update public.auth_email_otps
     set consumed_at = v_now
   where user_id = v_user_id
     and purpose = 'login_mfa'
     and consumed_at is null;

  update public.profiles
     set mfa_passed_until = v_passed_until
   where user_id = v_user_id
   returning id, library_id into v_profile_id, v_library_id;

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
  'codes on success, and promotes profiles.mfa_passed_until by 2 h. '
  'Replaces the verify-email-otp Edge Function to avoid Supabase Edge '
  'cold-start latency. Requires a Supabase Vault secret named '
  '''app_otp_signing_secret'' whose value matches the request-email-otp '
  'Edge Function''s OTP_SIGNING_SECRET env var.';

revoke all on function public.verify_email_otp(text) from public, anon;
grant execute on function public.verify_email_otp(text) to authenticated;
