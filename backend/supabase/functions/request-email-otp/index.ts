import { handleCors, jsonResponse, errorResponse } from '../_shared/cors.ts';
import { supabaseAdmin } from '../_shared/supabaseAdmin.ts';
import { requireAuth } from '../_shared/auth.ts';
import { generateCode, hashCode } from '../_shared/otp.ts';
import { sendEmail } from '../_shared/email.ts';
import { renderLoginOtpEmail } from '../_shared/email-templates/index.ts';
import { audit } from '../_shared/audit.ts';

// 10-minute TTL leaves plenty of room for inbox latency without making the
// code valuable enough to brute-force (5 attempts * 6-digit codes = 1 in 200k
// per send — acceptable given the rate limit below).
const OTP_TTL_MS = 10 * 60 * 1000;
// Cool-off window between sends per user. Stops the "click resend 50 times"
// scenario from spamming the user's inbox or burning email-provider credits.
const RESEND_COOLDOWN_MS = 60 * 1000;

const log = (step: string, extra: Record<string, unknown> = {}) => {
  console.log(
    JSON.stringify({ fn: 'request-email-otp', step, t: new Date().toISOString(), ...extra }),
  );
};

Deno.serve(async (req) => {
  // Top-level try/catch so any throw becomes a JSON error instead of a hung
  // request. Mirrors the verify-email-otp guard.
  try {
    const cors = handleCors(req);
    if (cors) return cors;
    if (req.method !== 'POST') return errorResponse('Method not allowed', 405);

    log('start', { method: req.method });

    let ctx;
    try {
      ctx = await requireAuth(req);
    } catch (e) {
      log('auth_failed', { err: (e as Error).message });
      return errorResponse((e as Error).message, 401);
    }
    log('auth_ok', { user_id: ctx.userId });

    if (!ctx.email) return errorResponse('No email on file for this account.', 400);

    const admin = supabaseAdmin();

    // Rate-limit: refuse to send if the user already has a non-consumed,
    // non-expired code that's younger than RESEND_COOLDOWN_MS.
    const cooldownCutoff = new Date(Date.now() - RESEND_COOLDOWN_MS).toISOString();
    const { data: recent, error: recentErr } = await admin
      .from('auth_email_otps')
      .select('id, created_at')
      .eq('user_id', ctx.userId)
      .eq('purpose', 'login_mfa')
      .is('consumed_at', null)
      .gt('created_at', cooldownCutoff)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (recentErr) {
      log('cooldown_select_err', { err: recentErr.message });
      return errorResponse(recentErr.message, 500);
    }
    if (recent) {
      const elapsed = Date.now() - new Date(recent.created_at).getTime();
      const retryInSec = Math.max(1, Math.ceil((RESEND_COOLDOWN_MS - elapsed) / 1000));
      log('cooldown_block', { retryInSec });
      return errorResponse(
        `A code was just sent. Please wait ${retryInSec}s before requesting another.`,
        429,
        { retry_after_seconds: retryInSec },
      );
    }

    // Invalidate every still-pending code for this user before issuing a new
    // one. Without this the inbox accumulates several "Your library sign-in
    // code" emails and the user can easily type the wrong code from the
    // wrong email — verify-email-otp now also accepts any non-consumed code
    // for the user, but we belt-and-braces it here too so there is exactly
    // one valid code at any moment.
    const { error: invalidateErr } = await admin
      .from('auth_email_otps')
      .update({ consumed_at: new Date().toISOString() })
      .eq('user_id', ctx.userId)
      .eq('purpose', 'login_mfa')
      .is('consumed_at', null);
    if (invalidateErr) {
      log('invalidate_err', { err: invalidateErr.message });
      return errorResponse(invalidateErr.message, 500);
    }
    log('invalidated_prior');

    const code = generateCode();
    const codeHash = await hashCode(code);
    const expiresAt = new Date(Date.now() + OTP_TTL_MS).toISOString();

    const { data: row, error: insErr } = await admin
      .from('auth_email_otps')
      .insert({
        user_id: ctx.userId,
        code_hash: codeHash,
        purpose: 'login_mfa',
        expires_at: expiresAt,
        attempts_remaining: 5,
      })
      .select('id')
      .single();
    if (insErr) {
      log('insert_err', { err: insErr.message });
      return errorResponse(insErr.message, 500);
    }
    log('inserted', { otp_id: row.id });

    const friendlyName = ctx.profile.full_name ?? ctx.email;
    const { subject, text, html } = renderLoginOtpEmail({
      code,
      recipientName: friendlyName,
      expiresInMinutes: Math.round(OTP_TTL_MS / 60_000),
    });
    try {
      await sendEmail({ to: ctx.email, subject, text, html });
    } catch (e) {
      // The OTP row is already in the DB; surface the SMTP failure but leave
      // the row so it expires naturally rather than retrying behind the user's
      // back. The frontend will let them tap Resend after the cooldown.
      console.error('[request-email-otp] sendEmail failed:', (e as Error).message);
      log('email_failed', { err: (e as Error).message });
      return errorResponse('Could not send email. Please try again shortly.', 502);
    }
    log('email_sent', { to: ctx.email });

    // Audit is fire-and-forget so a slow audit_logs insert can never delay
    // the user-visible response.
    audit({
      actor_id: ctx.profile.id,
      library_id: ctx.profile.library_id,
      action: 'mfa_email_requested',
      table_name: 'auth_email_otps',
      record_id: row.id,
      metadata: { email: ctx.email },
    }).catch((e) => console.error('[request-email-otp] audit failed:', (e as Error).message));

    log('done');
    return jsonResponse({ success: true, expires_at: expiresAt });
  } catch (e) {
    const err = e as Error;
    console.error('[request-email-otp] unhandled error:', err.message, err.stack);
    return errorResponse(err.message ?? 'Unexpected request-email-otp failure.', 500);
  }
});
