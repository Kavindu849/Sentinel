import { z } from 'zod';
import { handleCors, jsonResponse, errorResponse } from '../_shared/cors.ts';
import { supabaseAdmin } from '../_shared/supabaseAdmin.ts';
import { requireAuth, ensureActive } from '../_shared/auth.ts';
import { audit } from '../_shared/audit.ts';
import { sendEmail } from '../_shared/email.ts';
import { renderInvitationEmail } from '../_shared/email-templates/index.ts';
import { randomToken, sha256Hex } from '../_shared/hash.ts';

const ROLE_LABELS: Record<string, string> = {
  staff: 'Staff',
  library_admin: 'Library Administrator',
  system_admin: 'System Administrator',
};

const Body = z.object({
  email: z.string().email(),
  role: z.enum(['staff', 'library_admin', 'system_admin']),
  library_id: z.string().uuid().optional().nullable(),
});

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);

  let parsed;
  try { parsed = Body.parse(await req.json()); }
  catch (e) { return errorResponse(`Invalid input: ${(e as Error).message}`); }

  let ctx;
  try {
    ctx = await requireAuth(req);
    // A disabled admin shouldn't be able to mint new staff invitations.
    ensureActive(ctx);
  } catch (e) { return errorResponse((e as Error).message, 401); }

  // Authorization rules:
  //   * system_admin can invite anyone, anywhere
  //   * library_admin can invite staff/library_admin into THEIR own library
  if (parsed.role === 'system_admin' && ctx.profile.role !== 'system_admin') {
    return errorResponse('Only system administrators can invite system administrators.', 403);
  }

  // Library scope check
  let libraryId: string | null = parsed.library_id ?? null;
  if (parsed.role === 'system_admin') {
    libraryId = null;
  } else {
    if (ctx.profile.role !== 'system_admin') {
      // Force the inviter's library
      libraryId = ctx.profile.library_id;
    }
    if (!libraryId) return errorResponse('A library is required for staff/library_admin invitations.');
  }

  if (ctx.profile.role !== 'system_admin' && ctx.profile.role !== 'library_admin') {
    return errorResponse('Only library administrators or system admins can invite staff.', 403);
  }

  const admin = supabaseAdmin();
  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);

  // Look up the library name now so the email subject + body can be friendly.
  // System-admin invitations have no library, so this is conditional.
  let libraryName: string | null = null;
  if (libraryId) {
    const { data: lib } = await admin
      .from('libraries')
      .select('name')
      .eq('id', libraryId)
      .maybeSingle();
    libraryName = lib?.name ?? null;
  }

  const { data: row, error: insErr } = await admin
    .from('staff_invitations')
    .insert({
      email: parsed.email,
      role: parsed.role,
      library_id: libraryId,
      token_hash: tokenHash,
      invited_by: ctx.profile.id,
    })
    .select('id, library_id')
    .single();
  if (insErr) return errorResponse(`Could not create invitation: ${insErr.message}`, 500);

  // Send our own invitation email pointing directly at /accept-invite.
  // We deliberately don't use admin.auth.admin.inviteUserByEmail here:
  // that endpoint creates an unconfirmed auth.users row and sends a Supabase
  // verify-link that signs the user in before they reach our page, which
  // collides with our PKCE flow (the redirect lands with a ?code= but no
  // matching code_verifier, breaking session establishment) and pre-empts
  // our own user-creation step in accept-invitation. Instead, accept-invitation
  // creates the auth user when the recipient sets their password.
  const baseUrl = Deno.env.get('APP_BASE_URL') ?? 'http://localhost:5173';
  const acceptUrl = `${baseUrl}/accept-invite?token=${encodeURIComponent(token)}`;
  const roleLabel = ROLE_LABELS[parsed.role] ?? parsed.role;
  const orgLabel = libraryName ?? 'Municipal Library';

  const { subject, text, html } = renderInvitationEmail({
    acceptUrl,
    organisation: orgLabel,
    roleLabel,
  });

  try {
    await sendEmail({ to: parsed.email, subject, text, html });
  } catch (e) {
    // Roll back the invitation row to avoid an orphan token the recipient
    // can never act on.
    await admin.from('staff_invitations').delete().eq('id', row.id);
    return errorResponse(`Could not send invitation email: ${(e as Error).message}`, 500);
  }

  await audit({
    actor_id: ctx.profile.id,
    library_id: libraryId,
    action: 'staff_invited',
    table_name: 'staff_invitations',
    record_id: row.id,
    metadata: { email: parsed.email, role: parsed.role },
  });

  return jsonResponse({ success: true });
});
