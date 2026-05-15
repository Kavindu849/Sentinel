// DEPRECATED 2026-05-09: superseded by the public.verify_email_otp Postgres
// RPC (see backend/supabase/migrations/20260509000000_email_otp_verify_rpc.sql).
// The RPC is authoritative because it avoids Supabase Edge cold starts that
// pushed verify past the OTP's 10-minute TTL on the free tier. This Edge
// Function is kept deployed for one release as a safety fallback so we can
// roll back by changing one line in LoginPage.jsx (supabase.rpc -> invokeFunction)
// without redeploying the function. Safe to delete once the RPC is proven in
// production.
import { z } from 'zod';
import { handleCors, jsonResponse, errorResponse } from '../_shared/cors.ts';
import { supabaseAdmin } from '../_shared/supabaseAdmin.ts';
import { hashCode, constantTimeEquals } from '../_shared/otp.ts';
import { audit } from '../_shared/audit.ts';

const Body = z.object({
  code: z.string().regex(/^\d{6}$/, 'Code must be 6 digits.'),
});

// How long a successful verify keeps the AAL1 session promoted. Tightened
// from 8 h to 2 h to bound the blast radius of a session-token compromise
// (esp. on shared library terminals). Must stay in sync with the live
// public.verify_email_otp RPC (see migration
// 20260509000002_shorten_mfa_window_to_2h.sql) so this fallback Edge
// Function doesn't drift if anyone re-enables it.
const MFA_WINDOW_MS = 2 * 60 * 60 * 1000;

const log = (step: string, extra: Record<string, unknown> = {}) => {
  // Single tagged checkpoint format so the Supabase function logs are easy to
  // grep when the front end reports "stuck on Verifying...". Each checkpoint
  // also carries an ISO timestamp so we can spot a slow step inside the
  // sub-second resolution Supabase logging uses.
  console.log(
    JSON.stringify({ fn: 'verify-email-otp', step, t: new Date().toISOString(), ...extra }),
  );
};

Deno.serve(async (req) => {
  // Top-level try/catch: any throw below this line gets converted into a JSON
  // error response. Without this, an unhandled throw in supabase-js / network
  // / postgres trigger can leave the request hanging and the user staring at
  // "Verifying..." forever.
  try {
    const cors = handleCors(req);
    if (cors) return cors;
    if (req.method !== 'POST') return errorResponse('Method not allowed', 405);

    log('start', { method: req.method });

    let parsed;
    try {
      parsed = Body.parse(await req.json());
    } catch (e) {
      log('bad_input', { err: (e as Error).message });
      return errorResponse(`Invalid input: ${(e as Error).message}`);
    }

    // Inline-decode the JWT to get the user_id without round-tripping to
    // /auth/v1/user. Supabase's edge platform already verifies the JWT
    // before invoking us (we don't deploy with --no-verify-jwt), so we can
    // trust the claims. This was the single biggest contributor to the
    // cold-start latency that pushed users past the 25s front-end timeout.
    const authHeader = req.headers.get('Authorization') ?? '';
    if (!authHeader.toLowerCase().startsWith('bearer ')) {
      log('auth_failed', { err: 'no_bearer' });
      return errorResponse('Missing bearer token.', 401);
    }
    let userId: string;
    try {
      const token = authHeader.slice(7).trim();
      const parts = token.split('.');
      if (parts.length !== 3) throw new Error('Invalid bearer token.');
      const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/').padEnd(
        Math.ceil(parts[1].length / 4) * 4,
        '=',
      );
      const payload = JSON.parse(atob(b64)) as {
        sub?: string;
        exp?: number;
      };
      if (!payload?.sub) throw new Error('Invalid or expired session.');
      if (payload.exp && payload.exp * 1000 < Date.now() - 5_000) {
        throw new Error('Invalid or expired session.');
      }
      userId = payload.sub;
    } catch (e) {
      log('auth_failed', { err: (e as Error).message });
      return errorResponse((e as Error).message, 401);
    }
    log('auth_ok', { user_id: userId });

    const admin = supabaseAdmin();

    // Pull profile + every still-valid code in parallel. They don't depend
    // on each other (the profile lookup is only needed for the audit row
    // and the response shape), so issuing one round-trip instead of two
    // measurably improves cold-start time.
    const nowIso = new Date().toISOString();
    const [profileRes, otpRes] = await Promise.all([
      admin
        .from('profiles')
        .select('id, user_id, library_id')
        .eq('user_id', userId)
        .maybeSingle(),
      admin
        .from('auth_email_otps')
        .select('id, code_hash, expires_at, attempts_remaining, created_at')
        .eq('user_id', userId)
        .eq('purpose', 'login_mfa')
        .is('consumed_at', null)
        .gt('expires_at', nowIso)
        .order('created_at', { ascending: false }),
    ]);

    if (profileRes.error) {
      log('profile_select_err', { err: profileRes.error.message });
      return errorResponse(profileRes.error.message, 500);
    }
    const profile = profileRes.data;
    if (!profile) {
      log('profile_missing');
      return errorResponse('Your profile is not set up yet.', 401);
    }

    const candidates = otpRes.data;
    if (otpRes.error) {
      log('otp_select_err', { err: otpRes.error.message });
      return errorResponse(otpRes.error.message, 500);
    }
    log('otp_selected', { count: candidates?.length ?? 0 });

    if (!candidates || candidates.length === 0) {
      return errorResponse('No pending code. Please request a new one.', 404);
    }

    const submittedHash = await hashCode(parsed.code);
    log('hash_done');

    // Constant-time scan over candidates. Each per-row compare is constant
    // time; the per-row early-exit only skips rows already exhausted of
    // attempts, which leaks no information about the secret code.
    let matched: typeof candidates[number] | null = null;
    for (const row of candidates) {
      if (row.attempts_remaining <= 0) continue;
      if (constantTimeEquals(submittedHash, row.code_hash)) {
        matched = row;
        break;
      }
    }

    if (!matched) {
      const guessable = candidates.filter((c) => c.attempts_remaining > 0);
      if (guessable.length === 0) {
        // Every in-flight code is locked out. Don't keep them guessing.
        log('locked_out', { candidate_count: candidates.length });
        return errorResponse(
          'Too many incorrect attempts. Please request a new code.',
          429,
          { attempts_remaining: 0 },
        );
      }
      // Every still-guessable candidate consumes one attempt. Tracking
      // per-row prevents an inbox full of codes from increasing the
      // attacker's effective budget.
      const decrements = await Promise.all(
        guessable.map((c) =>
          admin
            .from('auth_email_otps')
            .update({ attempts_remaining: c.attempts_remaining - 1 })
            .eq('id', c.id)
            .select('attempts_remaining')
            .single(),
        ),
      );
      const minRemaining = decrements.reduce(
        (acc, r) => Math.min(acc, r.data?.attempts_remaining ?? 0),
        Number.POSITIVE_INFINITY,
      );
      const remaining = Number.isFinite(minRemaining) ? minRemaining : 0;
      log('wrong_code', { remaining });
      return errorResponse(
        `Incorrect code. ${remaining} attempt(s) remaining.`,
        400,
        { attempts_remaining: remaining },
      );
    }

    log('match', { otp_id: matched.id });

    // Success: mark consumed and promote the session. Also consume every
    // sibling so the user's inbox has at most one valid code at any moment.
    //
    // The two writes are independent (no FK or ordering between auth_email_otps
    // and profiles), so we fire them in parallel — on a cold start, two
    // sequential round-trips visibly add ~150–400 ms each, which is what
    // pushed real users past the front-end timeout. Promise.all halves that.
    const passedUntil = new Date(Date.now() + MFA_WINDOW_MS).toISOString();
    const consumedAt = new Date().toISOString();

    const [consumeRes, profRes] = await Promise.all([
      admin
        .from('auth_email_otps')
        .update({ consumed_at: consumedAt })
        .eq('user_id', userId)
        .eq('purpose', 'login_mfa')
        .is('consumed_at', null),
      admin
        .from('profiles')
        .update({ mfa_passed_until: passedUntil })
        .eq('user_id', userId),
    ]);
    if (consumeRes.error) {
      log('consume_err', { err: consumeRes.error.message });
      return errorResponse(consumeRes.error.message, 500);
    }
    if (profRes.error) {
      log('profile_update_err', { err: profRes.error.message });
      return errorResponse(profRes.error.message, 500);
    }
    log('consumed_and_profile_updated', { mfa_passed_until: passedUntil });

    // Fire-and-forget the audit insert. The audit_log trigger writes its own
    // row already; the explicit audit() entry is a nice-to-have, not worth
    // delaying the user-visible response (or risking a hang) over.
    audit({
      actor_id: profile.id,
      library_id: profile.library_id,
      action: 'mfa_email_passed',
      table_name: 'auth_email_otps',
      record_id: matched.id,
      metadata: { until: passedUntil },
    }).catch((e) => console.error('[verify-email-otp] audit failed:', (e as Error).message));

    log('done');
    return jsonResponse({ success: true, mfa_passed_until: passedUntil });
  } catch (e) {
    const err = e as Error;
    console.error('[verify-email-otp] unhandled error:', err.message, err.stack);
    return errorResponse(err.message ?? 'Unexpected verify-email-otp failure.', 500);
  }
});
